{
// ---------------------------------------------------------------- setup
const W = 1080, H = 1920, FPS = 30;
const ACC = '255,158,69', GOLD = '255,209,97';
const SITE = 'hhydrogen-chem.github.io/year-in-the-air'; // shown on every reel's last frame
const $ = id => document.getElementById(id);
const out = $('out'), cx2 = out.getContext('2d');
const SAMPLE = `2026-02-14 JFK LHR BA178 6h50
2026-02-21 LHR JFK BA117 8h05
2026-04-03 JFK LAX AA1 6h20
2026-04-08 LAX HNL HA11 5h45
2026-04-13 HNL JFK HA50 9h45
2026-07-01 JFK DXB EK202 12h10
2026-07-04 DXB BKK EK384 6h15
2026-07-10 BKK HND TG682 5h55
2026-07-16 HND JFK JL4 12h40
2026-10-09 JFK MEX AM403 5h10
2026-10-13 MEX JFK AM404 4h35`;

const AP = new Map();
let BA = null, BB = null; // border segment endpoints (unit vectors), Float32Array xyz
let ready = false, model = null, plan = null, audioBuf = null, audioKey = '';

// ---------------------------------------------------------------- vector math
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
const vec = (lat, lon) => { const a = rad(lat), o = rad(lon); return [Math.cos(a) * Math.cos(o), Math.cos(a) * Math.sin(o), Math.sin(a)]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scl = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const addv = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const nrm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const angv = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
const latlon = v => { v = nrm(v); return [deg(Math.asin(Math.max(-1, Math.min(1, v[2])))), deg(Math.atan2(v[1], v[0]))]; };
function slerp(a, b, t) {
  const om = angv(a, b); if (om < 1e-9) return a.slice();
  const s = Math.sin(om); return addv(scl(a, Math.sin((1 - t) * om) / s), scl(b, Math.sin(t * om) / s));
}
const clamp01 = t => Math.max(0, Math.min(1, t));
const ease = t => { t = clamp01(t); return 1 - (1 - t) ** 3; };
const eio = t => { t = clamp01(t); return t < 0.5 ? 4 * t ** 3 : 1 - ((-2 * t + 2) ** 3) / 2; };
const back = t => { t = clamp01(t); const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2; };
const KM = (a, b) => 6371.0088 * angv(a, b);

// ---------------------------------------------------------------- parsing
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 };
function parseLine(raw) {
  let s = ' ' + raw.toUpperCase().replace(/[,;|]/g, ' ') + ' ';
  let date = null, m;
  if ((m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) { date = [+m[1], +m[2], +m[3]]; s = s.replace(m[0], ' '); }
  else if ((m = s.match(/\b(\d{1,2})\s*(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEPT?|OCT|NOV|DEC)[A-Z]*\.?\s*(\d{4})\b/))) { date = [+m[3], MONTHS[m[2]], +m[1]]; s = s.replace(m[0], ' '); }
  else if ((m = s.match(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEPT?|OCT|NOV|DEC)[A-Z]*\.?\s*(\d{1,2}),?\s*(\d{4})\b/))) { date = [+m[3], MONTHS[m[1]], +m[2]]; s = s.replace(m[0], ' '); }
  else if ((m = s.match(/\b(\d{4})\/(\d{1,2})\/(\d{1,2})\b/))) { date = [+m[1], +m[2], +m[3]]; s = s.replace(m[0], ' '); }
  let hrs = null;
  if ((m = s.match(/\b(\d{1,2})\s*H\s*(\d{1,2})?\s*M?\b/))) { hrs = +m[1] + (m[2] ? +m[2] / 60 : 0); s = s.replace(m[0], ' '); }
  else if ((m = s.match(/\b(\d{1,2}):(\d{2})\b/)) && false) { /* times of day are ignored */ }
  s = s.replace(/\b\d{1,2}:\d{2}\b/g, ' ');
  const codes = [];
  for (const mm of s.matchAll(/\b([A-Z]{3})\b/g)) if (AP.has(mm[1])) codes.push([mm[1], mm.index]);
  if (codes.length < 2) return { error: true };
  const [o, d] = [codes[0], codes[1]];
  let rest = s.slice(0, o[1]) + ' ' + s.slice(o[1] + 3, d[1]) + ' ' + s.slice(d[1] + 3);
  let fl = '';
  if ((m = rest.match(/\b([A-Z][A-Z0-9]|[0-9][A-Z])\s?(\d{1,4})\b/))) fl = m[1] + ' ' + m[2];
  return { o: o[0], d: d[0], date, fl, hrs };
}
function parseText(text) {
  const legs = [], errs = [];
  text.split(/\r?\n/).forEach((ln, i) => {
    if (!ln.trim() || ln.trim().startsWith('#')) return;
    const r = parseLine(ln);
    if (r.error) errs.push(`Line ${i + 1}: need two airport codes (e.g. JFK LHR) — "${ln.trim().slice(0, 40)}"`);
    else if (r.o === r.d) errs.push(`Line ${i + 1}: from and to are the same airport`);
    else legs.push(r);
  });
  if (legs.length && legs.every(l => l.date)) {
    const k = l => l.date[0] * 10000 + l.date[1] * 100 + l.date[2];
    legs.forEach((l, i) => l._i = i);
    legs.sort((a, b) => k(a) - k(b) || a._i - b._i);
  }
  return { legs, errs };
}

// CSV import: find from / to / date / flight / duration columns
function parseCSV(txt) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (q) { if (c === '"') { if (txt[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  if (rows.length < 2) return '';
  const hd = rows[0].map(h => h.toLowerCase().trim());
  const find = re => hd.findIndex(h => re.test(h));
  let fi = find(/^(from|origin|dep(arture)?( airport)?( iata)?|departure airport)$/); if (fi < 0) fi = find(/from|origin|depart/);
  let ti = find(/^(to|dest(ination)?|arr(ival)?( airport)?( iata)?|arrival airport)$/); if (ti < 0) ti = find(/(^| )to( |$)|dest|arriv/);
  const di = find(/date/), ni = find(/flight( ?(no|number|#))?$|flight_number|^flight$/), ui = find(/duration|block|air ?time/);
  if (fi < 0 || ti < 0) return '';
  const code = v => { const m = (v || '').toUpperCase().match(/\b[A-Z]{3}\b/g) || []; return m.find(x => AP.has(x)) || ''; };
  const lines = [];
  for (const r of rows.slice(1)) {
    const o = code(r[fi]), d = code(r[ti]); if (!o || !d) continue;
    let dt = '';
    if (di >= 0 && r[di]) {
      const m = r[di].match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (m) dt = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      else { const p = new Date(r[di]); if (!isNaN(p)) dt = `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}-${String(p.getDate()).padStart(2, '0')}`; }
    }
    let dur = '';
    if (ui >= 0 && r[ui]) { const m = r[ui].match(/(\d{1,2}):(\d{2})/); if (m) dur = `${+m[1]}h${m[2]}`; else if (/\d+\s*h/i.test(r[ui])) dur = r[ui].replace(/\s+/g, ''); }
    const fl = ni >= 0 ? (r[ni] || '').replace(/\s+/g, '') : '';
    lines.push([dt, o, d, fl, dur].filter(Boolean).join(' '));
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- model
const fmtDate = d => d ? `${d[2]} ${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d[1] - 1]} ${d[0]}` : '';
const dayNum = d => Date.UTC(d[0], d[1] - 1, d[2]) / 864e5;
const cityName = c => (AP.get(c).city || c).replace(/\s*\(.*\)$/, '');

function buildModel(legs, homeIn) {
  const L = legs.map(l => {
    const a = AP.get(l.o), b = AP.get(l.d);
    const A = vec(a.lat, a.lon), Bv = vec(b.lat, b.lon), th = angv(A, Bv), km = 6371.0088 * th;
    const approx = l.hrs == null, hrs = approx ? km / 800 + 0.5 : l.hrs;
    const lift = Math.min(0.14, 0.42 * th);
    const pts = new Float32Array(240 * 3);
    for (let i = 0; i < 240; i++) {
      const t = i / 239, p = scl(slerp(A, Bv, t), 1 + lift * Math.sin(Math.PI * t));
      pts[i * 3] = p[0]; pts[i * 3 + 1] = p[1]; pts[i * 3 + 2] = p[2];
    }
    const mid = slerp(A, Bv, 0.5); let q = cross(A, Bv); q = nrm(q);
    const al = Math.min(0.3 * th, 0.3);
    const c1 = addv(scl(mid, Math.cos(al)), scl(q, Math.sin(al))), c2 = addv(scl(mid, Math.cos(al)), scl(q, -Math.sin(al)));
    const center = nrm(c1[2] < c2[2] ? c1 : c2);
    const R = Math.max(400, Math.min(8200, 0.62 * W / Math.max(2 * Math.sin(th / 2), 1e-6)));
    return { ...l, A, B: Bv, th, km, hrs, approx, pts, center, R };
  });
  // home airport
  let home = (homeIn || '').toUpperCase().trim();
  if (!AP.has(home)) {
    const cnt = {}; L.forEach(l => { cnt[l.o] = (cnt[l.o] || 0) + 1; cnt[l.d] = (cnt[l.d] || 0) + 1; });
    home = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || '';
  }
  const homeLegs = []; L.forEach((l, i) => { if (l.d === home) homeLegs.push(i); });
  const airports = new Set(); L.forEach(l => { airports.add(l.o); airports.add(l.d); });
  const countries = new Set([...airports].map(c => AP.get(c).cc).filter(Boolean));
  const km = L.reduce((s, l) => s + l.km, 0), hrs = L.reduce((s, l) => s + l.hrs, 0);
  const dated = L.length && L.every(l => l.date);
  const years = {}; L.forEach(l => { if (l.date) years[l.date[0]] = (years[l.date[0]] || 0) + 1; });
  const year = Object.keys(years).sort((a, b) => years[b] - years[a])[0] || String(new Date().getFullYear());
  let days = null;
  if (dated && home) {
    days = 0; let away = null;
    if (L[0].o !== home) away = dayNum([+year, 1, 1]);
    for (const l of L) {
      if (l.o === home && away == null) away = dayNum(l.date);
      if (l.d === home && away != null) { days += dayNum(l.date) + (l.hrs > 10 ? 1 : 0) - away + 1; away = null; }
    }
    if (away != null) days += dayNum(L[L.length - 1].date) - away + 1;
  }
  const longest = L.reduce((m, l) => Math.max(m, l.km), 0);
  return { legs: L, home, homeCity: home ? cityName(home) : '', homeLegs, airports: airports.size, countries: countries.size, km, hrs, days, longest, year };
}

// ---------------------------------------------------------------- timeline
const LEG_D = 2.75, FIN_D = 8.5;
function buildPlan(m, bpm) {
  const beat = 60 / bpm, leg = 4 * beat;
  const intro = Math.max(4, Math.round(3.0 / beat)) * beat, fin = Math.round(7.5 / beat) * beat;
  const tFin = intro + leg * m.legs.length;
  const p = { beat, leg, intro, fin, tFin, dur: tFin + fin, SL: LEG_D / leg, SF: FIN_D / fin, cams: [] };
  // precompute each leg's end camera
  const INTRO_END = [vec(24, m.legs.length ? AP.get(m.legs[0].o).lon : 0), 470];
  if (m.legs.length) {
    const a0 = AP.get(m.legs[0].o); INTRO_END[0] = vec(Math.max(-40, Math.min(50, a0.lat)), a0.lon);
  }
  p.introEnd = INTRO_END;
  for (let i = 0; i < m.legs.length; i++) p.cams.push(null);
  p.legCam = (i, tau) => {
    const L = m.legs[i];
    const [cA, RA] = i === 0 ? p.introEnd : p.legEnd(i - 1);
    const u = eio(tau / 1.05);
    const c = slerp(cA, L.center, u);
    let lR = Math.log(RA) + (Math.log(L.R) - Math.log(RA)) * u;
    const dth = angv(cA, L.center);
    const Rp = Math.max(420, 0.95 * W / Math.max(2 * Math.sin(dth / 2), 1e-6));
    lR += Math.sin(Math.PI * u) * (Math.min(lR, Math.log(Rp)) - lR);
    return [c, Math.exp(lR) * (1 + 0.06 * ease((tau - 0.8) / 1.95))];
  };
  p.legEnd = i => p.cams[i] || (p.cams[i] = p.legCam(i, LEG_D));
  for (let i = 0; i < m.legs.length; i++) p.legEnd(i);
  // hook camera starts on the centre of all routes
  let s = [0, 0, 0]; m.legs.forEach(l => { s = addv(s, l.A); s = addv(s, l.B); });
  const [hlat, hlon] = m.legs.length ? latlon(s) : [25, 0];
  p.hookStart = [Math.max(-20, Math.min(45, hlat)), hlon];
  return p;
}
const CY_LEG = 1010, CY_FIN = 640;
function camera(t) {
  const p = plan, m = model;
  if (t < p.intro || !m.legs.length) {
    const [ilat, ilon] = latlon(p.introEnd[0]);
    const u = eio(t / p.intro);
    let dl = ilon - p.hookStart[1]; if (dl < 0) dl += 360; // always spin eastward
    const lon = p.hookStart[1] + dl * eio(t / p.intro);
    const lat = p.hookStart[0] + (ilat - p.hookStart[0]) * u;
    const R = 400 + 70 * eio((t - p.intro * 0.55) / (p.intro * 0.45));
    return { c: vec(lat, lon), R, dim: 1, cy: CY_LEG };
  }
  if (t < p.tFin) {
    const i = Math.min(m.legs.length - 1, Math.floor((t - p.intro) / p.leg)), tau = (t - p.intro - i * p.leg) * p.SL;
    const [c, R] = p.legCam(i, tau);
    return { c, R, dim: 1, cy: CY_LEG };
  }
  const tf = (t - p.tFin) * p.SF, last = p.legEnd(m.legs.length - 1);
  const u = eio(tf / 2.4);
  let s = [0, 0, 0]; m.legs.forEach(l => { s = addv(s, l.A); s = addv(s, l.B); });
  const [slat, slon] = latlon(s);
  const cW = vec(Math.max(-10, Math.min(40, slat)), slon - 35 + 70 * eio((tf - 0.4) / 8));
  const c = slerp(last[0], cW, u);
  let R = Math.exp(Math.log(last[1]) + (Math.log(430) - Math.log(last[1])) * u);
  const v = eio((tf - 2.3) / 1.2); R = R + (340 - R) * v;
  return { c, R, dim: 1 - 0.25 * ease((tf - 2.6) / 1), cy: CY_LEG + (CY_FIN - CY_LEG) * v };
}
function basis(cam) {
  const [lat, lon] = latlon(cam.c), la = rad(lat), lo = rad(lon);
  cam.C = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  cam.E = [-Math.sin(lo), Math.cos(lo), 0];
  cam.N = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
  return cam;
}
function proj(cam, x, y, z) {
  const px = x * cam.E[0] + y * cam.E[1] + z * cam.E[2], py = x * cam.N[0] + y * cam.N[1] + z * cam.N[2], pz = x * cam.C[0] + y * cam.C[1] + z * cam.C[2];
  return [540 + cam.R * px, cam.cy - cam.R * py, pz > 0 || px * px + py * py > 1, pz];
}

// ---------------------------------------------------------------- WebGL globe
const glc = document.createElement('canvas'); glc.width = W; glc.height = H;
const gl = glc.getContext('webgl', { preserveDrawingBuffer: true, antialias: false });
let prog = null, U = {};
const VS = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
const FS = `precision highp float;
uniform sampler2D T;uniform vec3 uC,uE,uN;uniform float uR,uCY,uDim;uniform vec2 uRes;
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
void main(){
 float px=gl_FragCoord.x,py=uRes.y-gl_FragCoord.y,t=py/uRes.y;
 vec3 bg=vec3(.012+.02*(1.-t),.018+.028*(1.-t),.035+.05*(1.-t));
 if(h21(floor(vec2(px,py)))>.9993){float s=h21(floor(vec2(py,px))+7.);s=.25+.6*s*s;bg+=vec3(s,s,s*1.05);}
 vec3 col=bg;
 float x=(px-540.)/uR,y=(uCY-py)/uR,r2=x*x+y*y,rr=sqrt(r2);
 if(r2<1.){
  float z=sqrt(1.-r2);vec3 p=x*uE+y*uN+z*uC;
  float lat=degrees(asin(clamp(p.z,-1.,1.))),lon=degrees(atan(p.y,p.x));
  float v=texture2D(T,vec2((lon+180.)/360.,(90.-lat)/180.)).r;
  float land=smoothstep(.42,.58,v),coast=exp(-(v-.5)*(v-.5)/.012);
  vec3 c=mix(vec3(.030,.068,.125),vec3(.165,.195,.235),land)+coast*vec3(.10,.14,.20);
  float wz=57.29578/uR/max(z,.05)*.8;
  float dl=abs(lat-10.*floor(lat/10.+.5)),dn=abs(lon-10.*floor(lon/10.+.5))*cos(radians(lat));
  float g=clamp(max(0.,1.-dl/wz)+max(0.,1.-dn/wz),0.,1.);
  c+=g*vec3(.035,.05,.07);
  float dif=max(0.,x*-.45+y*.55+z*.70);c*=.50+.62*dif;
  c+=pow(1.-z,3.)*vec3(.10,.25,.55);
  col=mix(bg,c,smoothstep(1.,1.-1.5/uR,rr));
 }
 if(rr>1.-2./uR){float d=max(0.,(rr-1.)*uR);col+=exp(-d/(.035*uR+8.))*.55*vec3(.18,.38,.85);}
 gl_FragColor=vec4(min(col*uDim,vec3(1.)),1.);
}`;
function initGL(img) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog); gl.useProgram(prog);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, img);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  for (const n of ['uC', 'uE', 'uN', 'uR', 'uCY', 'uDim', 'uRes', 'T']) U[n] = gl.getUniformLocation(prog, n);
  gl.uniform2f(U.uRes, W, H); gl.uniform1i(U.T, 0); gl.viewport(0, 0, W, H);
}
function drawGlobe(cam) {
  gl.uniform3fv(U.uC, cam.C); gl.uniform3fv(U.uE, cam.E); gl.uniform3fv(U.uN, cam.N);
  gl.uniform1f(U.uR, cam.R); gl.uniform1f(U.uCY, cam.cy); gl.uniform1f(U.uDim, cam.dim);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// ---------------------------------------------------------------- 2D overlay
const c = cx2;
function font(size, w = 700) { c.font = `${w} ${size}px Montserrat, system-ui, sans-serif`; }
function tw(s, sp) { return c.measureText(s).width + sp * Math.max(0, [...s].length - 1); }
function text(s, x, y, size, o = {}) {
  const w = o.w || 700, sp = o.sp || 0; font(size, w);
  let width = tw(s, sp);
  if (o.maxw && width > o.maxw) { size *= o.maxw / width; font(size, w); width = tw(s, sp); }
  if (o.anchor === 'c') x -= width / 2; else if (o.anchor === 'r') x -= width;
  c.fillStyle = `rgba(${o.col || '255,255,255'},${o.a == null ? 1 : o.a})`;
  if (sp) { for (const ch of s) { c.fillText(ch, x, y); x += c.measureText(ch).width + sp; } }
  else c.fillText(s, x, y);
  return width;
}
function glowDot(x, y, r, col, a) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${col},${0.6 * a})`); g.addColorStop(1, `rgba(${col},0)`);
  c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 2 * Math.PI); c.fill();
}
function pill(x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}
function plane(x, y, ang, s) {
  c.save(); c.translate(x, y); c.rotate(ang); c.scale(s, s); c.beginPath();
  c.moveTo(18, 0); c.bezierCurveTo(18, -2.4, 14, -3, 10, -3); c.lineTo(2, -3); c.lineTo(-6, -17); c.lineTo(-10, -17); c.lineTo(-5, -3);
  c.lineTo(-13, -3); c.lineTo(-17, -8); c.lineTo(-20, -8); c.lineTo(-17.5, 0); c.lineTo(-20, 8); c.lineTo(-17, 8); c.lineTo(-13, 3);
  c.lineTo(-5, 3); c.lineTo(-10, 17); c.lineTo(-6, 17); c.lineTo(2, 3); c.lineTo(10, 3); c.bezierCurveTo(14, 3, 18, 2.4, 18, 0);
  c.closePath(); c.fillStyle = '#fff'; c.fill(); c.restore();
}
function label(x, y, code, a, side) {
  if (a <= 0) return;
  const name = cityName(code); font(34); const w = Math.min(c.measureText(name).width, 520);
  const tx = side === 'r' ? x + 22 : x - 22 - w, ty = y - 8;
  c.fillStyle = `rgba(5,8,15,${0.55 * a})`; pill(tx - 12, ty - 34, w + 24, 76, 14); c.fill();
  text(name, tx, ty, 34, { a, maxw: 520 }); text(code, tx, ty + 30, 21, { col: ACC, a, sp: 3 });
}
function scrims() {
  let g = c.createLinearGradient(0, 0, 0, 520); g.addColorStop(0, 'rgba(0,0,0,.78)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, W, 520);
  g = c.createLinearGradient(0, 1250, 0, H); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.45, 'rgba(0,0,0,.7)'); g.addColorStop(1, 'rgba(0,0,0,.9)');
  c.fillStyle = g; c.fillRect(0, 1250, W, H - 1250);
}
const fmtH = h => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const nf = n => Math.round(n).toLocaleString('en-US');

function phase(t) {
  const p = plan, n = model.legs.length;
  if (t >= p.tFin) return { cur: n, tau: 0, fin: true };
  if (t < p.intro) return { cur: -1, tau: 0, fin: false };
  const cur = Math.min(n - 1, Math.floor((t - p.intro) / p.leg));
  return { cur, tau: (t - p.intro - cur * p.leg) * p.SL, fin: false };
}
function counts(cur, tau, fin) {
  const m = model;
  if (fin) return [m.km, m.legs.length, m.hrs, m.homeLegs.length];
  let km = 0, hrs = 0, f = 0, h = 0;
  m.legs.forEach((l, i) => {
    const pr = i < cur ? 1 : i === cur ? ease((tau - 0.75) / 1.35) : 0;
    km += l.km * pr; hrs += l.hrs * pr;
    if (pr >= 1) { f++; if (l.d === m.home) h++; }
  });
  return [km, f, hrs, h];
}

function overlay(t, cam) {
  const m = model, { cur, tau, fin } = phase(t);
  const hook = cur < 0, hookA = hook ? 1 - ease((t - plan.intro * 0.63) / 0.8) : 1;
  const prog = i => (fin || hook || i < cur) ? 1 : i > cur ? 0 : ease((tau - 0.75) / 1.35);
  const R = cam.R;
  // borders
  if (R > 380 && BA) {
    c.lineWidth = R > 1500 ? 1.4 : 1; c.strokeStyle = 'rgba(140,173,217,.22)'; c.beginPath();
    for (let i = 0; i < BA.length; i += 3) {
      const a = proj(cam, BA[i], BA[i + 1], BA[i + 2]); if (a[3] <= 0.02) continue;
      const b = proj(cam, BB[i], BB[i + 1], BB[i + 2]); if (b[3] <= 0.02) continue;
      if ((a[0] < -50 || a[0] > W + 50 || a[1] < -50 || a[1] > H + 50) && (b[0] < -50 || b[0] > W + 50 || b[1] < -50 || b[1] > H + 50)) continue;
      c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]);
    }
    c.stroke();
  }
  c.lineCap = 'round'; c.lineJoin = 'round';
  const visited = new Set(); let head = null;
  const kb = 0.2 * clamp01((R - 600) / 1400);
  m.legs.forEach((L, i) => {
    const pr = prog(i); if (pr <= 0) return;
    visited.add(L.o); if (pr >= 1) visited.add(L.d);
    const N = 240, X = new Float32Array(N), Y = new Float32Array(N), V = new Uint8Array(N);
    for (let k = 0; k < N; k++) { const q = proj(cam, L.pts[k * 3], L.pts[k * 3 + 1], L.pts[k * 3 + 2]); X[k] = q[0]; Y[k] = q[1]; V[k] = q[2] ? 1 : 0; }
    if (kb > 0) {
      const dx = X[N - 1] - X[0], dy = Y[N - 1] - Y[0], ln = Math.hypot(dx, dy);
      if (ln > 1) {
        let nx = -dy / ln, ny = dx / ln; if (ny > 0 || (Math.abs(ny) < 0.25 && nx > 0)) { nx = -nx; ny = -ny; }
        for (let k = 0; k < N; k++) { const bw = kb * Math.min(ln, 1400) * Math.sin(Math.PI * k / (N - 1)); X[k] += nx * bw; Y[k] += ny * bw; }
      }
    }
    const K = Math.max(2, Math.floor(N * pr));
    const path = () => { c.beginPath(); let on = false; for (let k = 0; k < K; k++) { if (V[k]) { on ? c.lineTo(X[k], Y[k]) : c.moveTo(X[k], Y[k]); on = true; } else on = false; } };
    const active = i === cur, recent = active || (i === cur - 1 && tau < 1);
    if (recent) {
      const al = 0.45 + 0.55 * (active ? 1 : 1 - ease(tau));
      for (const [lw, aa] of [[16, 0.1], [8, 0.2], [3.6, 1]]) { c.lineWidth = lw; c.strokeStyle = `rgba(${ACC},${aa * al})`; path(); c.stroke(); }
    } else {
      c.lineWidth = fin || hook ? 3 : 2.2; c.strokeStyle = `rgba(${ACC},${hook ? 0.9 * hookA : fin ? 0.75 : 0.45})`; path(); c.stroke();
    }
    if (active && pr > 0 && pr < 1 && V[K - 1]) { const j = K - 1, j0 = Math.max(0, j - 3); head = [X[j], Y[j], Math.atan2(Y[j] - Y[j0], X[j] - X[j0])]; }
  });
  for (const code of visited) {
    const a = AP.get(code), v = vec(a.lat, a.lon); if (dot(v, cam.C) < 0) continue;
    const q = proj(cam, v[0], v[1], v[2]);
    glowDot(q[0], q[1], 22, ACC, 0.8 * hookA);
    c.fillStyle = `rgba(255,255,255,${hookA})`; c.beginPath(); c.arc(q[0], q[1], 5, 0, 2 * Math.PI); c.fill();
  }
  if (head) { glowDot(head[0], head[1], 46, '255,230,190', 1); plane(head[0], head[1], head[2], 1.35); }
  if (cur >= 0 && !fin) {
    const L = m.legs[cur];
    const po = proj(cam, ...L.A), pd = proj(cam, ...L.B);
    const la = ease((tau - 0.55) / 0.4) * (1 - ease((tau - 2.45) / 0.3));
    let so = po[0] < pd[0] ? 'l' : 'r', sd = so === 'l' ? 'r' : 'l';
    if (Math.abs(po[0] - pd[0]) < 120) { so = 'l'; sd = 'r'; }
    const fix = (x, s) => x > W - 300 ? 'l' : x < 300 ? 'r' : s;
    label(po[0], po[1], L.o, la, fix(po[0], so));
    label(pd[0], pd[1], L.d, la * ease((tau - 1.85) / 0.35), fix(pd[0], sd));
    if (tau > 2.05 && tau < 2.65) {
      const q = (tau - 2.05) / 0.6; c.lineWidth = 3; c.strokeStyle = `rgba(${ACC},${1 - q})`;
      c.beginPath(); c.arc(pd[0], pd[1], 10 + 60 * q, 0, 2 * Math.PI); c.stroke();
    }
  }
  scrims();
  hud(t, cur, tau, fin);
}

function hud(t, cur, tau, fin) {
  const m = model, nHome = m.homeLegs.length, homeUp = m.homeCity.toUpperCase();
  const yr = m.year;
  if (cur < 0) {
    const out_ = 1 - ease((t - plan.intro * 0.78) / 0.4);
    const p2 = 0.82 + 0.18 * back(t / 0.3), p3 = 0.6 + 0.4 * ease(t / 0.4);
    const hookLine = ($('hook').value.trim() || `POV: my ${yr} in the air`).toUpperCase();
    text(hookLine, W / 2, 250, 36, { col: ACC, a: out_, sp: 6, anchor: 'c', maxw: W - 100 });
    c.save(); c.translate(W / 2, 420); c.scale(p2, p2); text(`${nf(m.km)} KM`, 0, 0, 150, { a: out_, anchor: 'c', maxw: W - 80 }); c.restore();
    text('IN THE AIR', W / 2, 510, 62, { a: out_, sp: 10, anchor: 'c' });
    const sub = [`${m.legs.length} FLIGHTS`, `${m.countries} ${m.countries === 1 ? 'COUNTRY' : 'COUNTRIES'}`];
    if (nHome) sub.push(`${nHome}× BACK TO ${homeUp}`);
    text(sub.join('  ·  '), W / 2, 1620, 30, { a: 0.9 * out_ * p3, sp: 3, anchor: 'c', maxw: W - 90 });
    const nm = $('name').value.trim(); if (nm) text(nm, W / 2, 1685, 34, { w: 400, a: 0.7 * out_ * p3, anchor: 'c', maxw: W - 100 });
    return;
  }
  const aH = ease((t - plan.intro + 0.2) / 0.6) * (1 - ease(((t - plan.tFin) * plan.SF - 1.8) / 0.6));
  const [km, f, hrs, h] = counts(cur, tau, fin);
  if (aH > 0) {
    text(`${yr}  ·  YEAR IN THE AIR`, 70, 150, 24, { col: ACC, a: aH, sp: 5 });
    [[nf(km), 'KM FLOWN', 70], [`${f}/${m.legs.length}`, 'FLIGHTS', 520], [String(Math.floor(hrs)), 'HOURS IN AIR', 800]].forEach(([v, l, x]) => {
      text(v, x, 238, 64, { a: aH, maxw: x === 70 ? 420 : 250 }); text(l, x + 3, 274, 19, { a: 0.6 * aH, sp: 3 });
    });
    if (nHome) {
      const lab = `BACK TO ${homeUp}`;
      const lw = text(lab, 70, 340, 19, { a: 0.6 * aH, sp: 3, maxw: 300 });
      const n6 = Math.min(nHome, 12), step = n6 > 8 ? 34 : 46, x0 = 70 + lw + 40;
      for (let k = 0; k < n6; k++) {
        const x = x0 + k * step, y = 333, filled = k < Math.min(h, 12);
        let pop = 1;
        if (filled && k === h - 1 && cur < m.legs.length && m.legs[cur] && m.legs[cur].d === m.home && !fin) pop = back((tau - 2.1) / 0.45);
        c.lineWidth = 2.2; c.strokeStyle = `rgba(255,255,255,${0.35 * aH})`; c.beginPath(); c.arc(x, y, 13, 0, 2 * Math.PI); c.stroke();
        if (filled) { glowDot(x, y, 26 * pop, GOLD, aH); c.fillStyle = `rgba(${GOLD},${aH})`; c.beginPath(); c.arc(x, y, 9.5 * pop, 0, 2 * Math.PI); c.fill(); }
      }
      text(`${h}/${nHome}`, x0 + n6 * step + 4, 342, 26, { col: GOLD, a: aH });
    }
  }
  if (cur >= 0 && !fin) {
    const L = m.legs[cur];
    const ia = ease((tau - 0.35) / 0.4) * (1 - ease((tau - 2.45) / 0.3)), dy = (1 - ease((tau - 0.35) / 0.5)) * 40;
    if (ia > 0) {
      const y0 = 1520 + dy;
      text(`FLIGHT ${String(cur + 1).padStart(2, '0')}${L.date ? '  ·  ' + fmtDate(L.date) : ''}`, 70, y0, 26, { col: ACC, a: ia, sp: 4 });
      text(`${cityName(L.o).toUpperCase()} → ${cityName(L.d).toUpperCase()}`, 66, y0 + 88, 76, { a: ia, maxw: W - 140 });
      text(`${L.o}  →  ${L.d}${L.fl ? '     ' + L.fl : ''}`, 70, y0 + 146, 30, { w: 400, a: 0.7 * ia, sp: 2 });
      text(`${nf(L.km)} km`, 70, y0 + 222, 46, { a: ia });
      text((L.approx ? '≈ ' : '') + fmtH(L.hrs), 420, y0 + 222, 46, { a: ia });
      text('DISTANCE', 72, y0 + 256, 18, { a: 0.55 * ia, sp: 3 }); text('IN THE AIR', 422, y0 + 256, 18, { a: 0.55 * ia, sp: 3 });
    }
    if (L.d === m.home) {
      const ba = tau < 2.45 ? back((tau - 2.05) / 0.4) : 1, bA = ease((tau - 2.05) / 0.25) * (1 - ease((tau - 2.5) / 0.25));
      if (bA > 0) {
        c.save(); c.translate(W / 2, 470); c.scale(ba, ba);
        font(30); const s = `HOME AGAIN  ·  ${homeUp}  ×${h}`, w = Math.min(tw(s, 3) + 60, W - 60);
        c.fillStyle = `rgba(${GOLD},${0.95 * bA})`; pill(-w / 2, -32, w, 64, 32); c.fill();
        text(s, 0, 11, 30, { col: '20,15,8', a: bA, sp: 3, anchor: 'c', maxw: w - 50 });
        c.restore();
      }
    }
  }
  if (fin) finale((t - plan.tFin) * plan.SF);
}

function finale(tf) {
  const m = model, a = ease((tf - 2.8) / 0.8); if (a <= 0) return;
  const LX = 90;
  text(`${m.year}  ·  YEAR IN THE AIR`, W / 2, 170, 30, { col: ACC, a, sp: 5, anchor: 'c' });
  const nm = $('name').value.trim(); if (nm) text(nm, W / 2, 220, 30, { w: 400, a: 0.65 * a, anchor: 'c', maxw: W - 120 });
  text(nf(m.km * ease((tf - 3) / 1.6)), LX - 6, 1180, 176, { a, maxw: W - 2 * LX });
  text('KILOMETRES FLOWN', LX, 1238, 32, { col: ACC, a, sp: 6 });
  text(`${(m.km / 40075).toFixed(1)}× AROUND THE EARTH`, LX, 1282, 24, { a: 0.65 * a, sp: 4 });
  const gy = 1330;
  c.strokeStyle = `rgba(255,255,255,${0.25 * a})`; c.lineWidth = 2; c.beginPath(); c.moveTo(LX, gy); c.lineTo(LX + (W - 2 * LX) * ease((tf - 3.4) / 0.7), gy); c.stroke();
  const grid = [[String(m.legs.length), 'FLIGHTS'], [String(Math.floor(m.hrs)), 'HOURS IN\nTHE AIR'],
    m.days != null ? [String(m.days), 'DAYS AWAY'] : [nf(m.longest), 'KM LONGEST\nFLIGHT'],
    [String(m.airports), 'AIRPORTS'], [String(m.countries), m.countries === 1 ? 'COUNTRY' : 'COUNTRIES'],
    m.homeLegs.length ? [`${m.homeLegs.length}×`, `BACK TO\n${m.homeCity.toUpperCase()}`, GOLD] : [`${Math.round(m.km / m.legs.length).toLocaleString('en-US')}`, 'KM PER\nFLIGHT']];
  const colw = (W - 2 * LX) / 3;
  grid.forEach(([num, lab, col], i) => {
    const r = Math.floor(i / 3), cc = i % 3, ai = ease((tf - 3.6 - 0.14 * i) / 0.5) * a; if (ai <= 0) return;
    const x = LX + cc * colw, y = gy + 115 + r * 215 + (1 - ai) * 30;
    text(num, x, y, 88, { col, a: ai, maxw: colw - 20 });
    lab.split('\n').forEach((ln, j) => text(ln, x + 3, y + 46 + j * 32, 23, { a: 0.7 * ai, sp: 3, col, maxw: colw - 24 }));
  });  const ea = ease((tf - 4.6) / 0.6) * a;
  if (ea > 0) {
    text('MAKE YOURS', W / 2, 1808, 22, { col: ACC, a: ea, sp: 6, anchor: 'c' });
    text(SITE, W / 2, 1852, 30, { w: 600, a: 0.9 * ea, anchor: 'c', maxw: W - 120 });
  }
}

function frame(t) {
  const cam = basis(camera(t));
  drawGlobe(cam);
  c.globalAlpha = 1; c.drawImage(glc, 0, 0);
  overlay(t, cam);
  const fade = 1 - ease((t - plan.dur + 0.7) / 0.7);
  if (fade < 1) { c.fillStyle = `rgba(0,0,0,${1 - fade})`; c.fillRect(0, 0, W, H); }
}
function emptyFrame() {
  c.fillStyle = '#05080f'; c.fillRect(0, 0, W, H);
  text('ADD A FLIGHT TO START', W / 2, H / 2, 40, { col: ACC, sp: 4, anchor: 'c' });
}

// ---------------------------------------------------------------- UI state
let playing = false, t0 = 0, tNow = 0, actx = null, src = null, rafId = 0;
const bpm = () => +document.querySelector('input[name=speed]:checked').value;
function rebuild() {
  if (!ready) return;
  const { legs, errs } = parseText($('flights').value);
  $('errs').textContent = errs.slice(0, 6).join('\n') + (errs.length > 6 ? `\n…and ${errs.length - 6} more` : '');
  model = buildModel(legs, $('home').value);
  $('home').placeholder = model.home ? `Auto: ${model.home}` : 'Auto';
  plan = legs.length ? buildPlan(model, bpm()) : null;
  renderStats();
  if (!plan) { stop(); emptyFrame(); updTime(0); return; }
  if (!playing) { tNow = Math.min(tNow, plan.dur - 0.01); if (tNow === 0) tNow = Math.min(1.2, plan.intro * 0.4); frame(tNow); updTime(tNow); }
  try { localStorage.setItem('yita.flights', $('flights').value); } catch (e) { }
}
function renderStats() {
  const m = model, el = $('stats');
  const items = [[nf(m.km), 'km flown'], [m.legs.length, 'flights'], [Math.floor(m.hrs), 'hours in the air'],
    [m.days != null ? m.days : '–', 'days away'], [m.airports, 'airports'], [m.countries, m.countries === 1 ? 'country' : 'countries']];
  el.replaceChildren(...items.map(([v, l]) => { const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = v; const s = document.createElement('span'); s.textContent = l; d.append(b, s); return d; }));
  if (m.home) { const d = document.createElement('div'); d.className = 'home'; const b = document.createElement('b'); b.textContent = `${m.homeLegs.length}×`; const s = document.createElement('span'); s.textContent = `back to ${m.homeCity}`; d.append(b, s); el.append(d); }
  $('sampleNote').hidden = $('flights').value.trim() !== SAMPLE.trim();
}
const updTime = t => { $('tm').textContent = plan ? `${t.toFixed(1)} / ${plan.dur.toFixed(1)} s` : '0.0 / 0.0 s'; if (plan) $('scrub').value = Math.round(1000 * t / plan.dur); };

async function getAudio() {
  const key = JSON.stringify([plan.dur, plan.beat, model.legs.length, model.homeLegs]);
  if (audioBuf && audioKey === key) return audioBuf;
  audioBuf = await window.renderScore({ dur: plan.dur, intro: plan.intro, leg: plan.leg, beat: plan.beat, nLegs: model.legs.length, tFin: plan.tFin, homeLegs: model.homeLegs, chimeAt: 2.05 / plan.SL });
  audioKey = key; return audioBuf;
}
async function play() {
  if (!plan) return;
  if (playing) { stop(); return; }
  playing = true; $('play').textContent = '❚❚'; $('play').setAttribute('aria-label', 'Pause preview');
  if (tNow >= plan.dur - 0.05) tNow = 0;
  try {
    if ($('music').checked) {
      actx = actx || new AudioContext(); await actx.resume();
      const buf = await getAudio(); if (!playing) return;
      src = actx.createBufferSource(); src.buffer = buf; src.connect(actx.destination);
      const start = actx.currentTime + 0.05; src.start(start, tNow); t0 = start - tNow;
    } else { actx = null; t0 = performance.now() / 1000 - tNow; }
  } catch (e) { actx = null; t0 = performance.now() / 1000 - tNow; }
  const clock = () => src && actx ? actx.currentTime - t0 : performance.now() / 1000 - t0;
  const loop = () => {
    if (!playing) return;
    tNow = Math.max(0, clock());
    if (tNow >= plan.dur) { tNow = plan.dur - 0.001; frame(tNow); updTime(tNow); stop(); return; }
    frame(tNow); updTime(tNow); rafId = requestAnimationFrame(loop);
  };
  loop();
}
function stop() {
  playing = false; cancelAnimationFrame(rafId);
  if (src) { try { src.stop(); } catch (e) { } src = null; }
  $('play').textContent = '▶'; $('play').setAttribute('aria-label', 'Play preview');
}

// ---------------------------------------------------------------- export
let lastBlob = null, lastName = '';
const setProg = (f, msg) => { $('bar').style.width = `${Math.round(f * 100)}%`; if (msg) $('status').textContent = msg; };
async function makeMP4() {
  if (!plan) return;
  stop(); $('make').disabled = true; $('save').hidden = true; hideVideo();
  try {
    if (!('VideoEncoder' in window) || !window.Mp4Muxer) { await recordRealtime(); return; }
    const vcfgs = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028'].map(codec => ({ codec, width: W, height: H, bitrate: 9e6, framerate: FPS, avc: { format: 'avc' } }));
    let vcfg = null;
    for (const cfg of vcfgs) { try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) { vcfg = cfg; break; } } catch (e) { } }
    if (!vcfg) { await recordRealtime(); return; }
    let acodec = null, abuf = null;
    if ($('music').checked) {
      setProg(0, 'Composing the soundtrack…'); abuf = await getAudio();
      for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
        try { if ((await AudioEncoder.isConfigSupported({ codec, sampleRate: 44100, numberOfChannels: 2, bitrate: 192000 })).supported) { acodec = [codec, mux]; break; } } catch (e) { }
      }
    }
    const target = new Mp4Muxer.ArrayBufferTarget();
    const muxer = new Mp4Muxer.Muxer({ target, fastStart: 'in-memory', firstTimestampBehavior: 'offset',
      video: { codec: 'avc', width: W, height: H, frameRate: FPS },
      ...(acodec ? { audio: { codec: acodec[1], sampleRate: 44100, numberOfChannels: 2 } } : {}) });
    let err = null;
    const venc = new VideoEncoder({ output: (ch, meta) => muxer.addVideoChunk(ch, meta), error: e => err = e });
    venc.configure(vcfg);
    if (acodec) {
      const aenc = new AudioEncoder({ output: (ch, meta) => muxer.addAudioChunk(ch, meta), error: e => err = e });
      aenc.configure({ codec: acodec[0], sampleRate: 44100, numberOfChannels: 2, bitrate: 192000 });
      const L = abuf.getChannelData(0), Rr = abuf.getChannelData(1), step = 4410;
      for (let i = 0; i < abuf.length; i += step) {
        const n = Math.min(step, abuf.length - i), d = new Float32Array(n * 2);
        d.set(L.subarray(i, i + n), 0); d.set(Rr.subarray(i, i + n), n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: 44100, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i / 44100 * 1e6), data: d });
        aenc.encode(ad); ad.close();
      }
      await aenc.flush(); aenc.close();
    }
    const total = Math.round(plan.dur * FPS), t_start = performance.now();
    for (let k = 0; k < total; k++) {
      if (err) throw err;
      frame(k / FPS);
      const vf = new VideoFrame(out, { timestamp: Math.round(k * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      venc.encode(vf, { keyFrame: k % 60 === 0 }); vf.close();
      while (venc.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 4));
      if (k % 6 === 0) {
        const el = (performance.now() - t_start) / 1000, eta = k ? el / k * (total - k) : 0;
        setProg(k / total, `Rendering frame ${k + 1} of ${total}${k > 30 ? ` · about ${Math.ceil(eta)} s left` : ''}`);
        await new Promise(r => setTimeout(r, 0));
      }
    }
    await venc.flush(); venc.close(); if (err) throw err;
    muxer.finalize();
    finish(new Blob([target.buffer], { type: 'video/mp4' }), 'mp4');
  } catch (e) {
    console.error(e); setProg(0, `Couldn't make the video here: ${e.message || e}. Try Chrome or Edge on a computer.`);
  } finally { $('make').disabled = false; }
}
// fallback: record the canvas in real time (WebM) where WebCodecs is missing
async function recordRealtime() {
  if (!out.captureStream || !window.MediaRecorder) throw new Error('this browser cannot record video');
  setProg(0, 'Recording in real time (this browser has no fast encoder)…');
  const vs = out.captureStream(FPS), tracks = [...vs.getVideoTracks()];
  let ac = null;
  if ($('music').checked) {
    const buf = await getAudio(); ac = new AudioContext(); const s = ac.createBufferSource(); s.buffer = buf;
    const dst = ac.createMediaStreamDestination(); s.connect(dst); tracks.push(...dst.stream.getAudioTracks()); s.start(ac.currentTime + 0.05);
  }
  const mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)) || '';
  const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime, videoBitsPerSecond: 9e6 }); const chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(r => rec.onstop = r); rec.start(250);
  const st = performance.now() / 1000 + 0.05;
  await new Promise(res => { const loop = () => { const t = performance.now() / 1000 - st; if (t >= plan.dur) return res(); frame(Math.max(0, t)); setProg(t / plan.dur); requestAnimationFrame(loop); }; loop(); });
  rec.stop(); await done; if (ac) ac.close();
  const ext = (mime.includes('mp4') ? 'mp4' : 'webm');
  finish(new Blob(chunks, { type: mime || 'video/webm' }), ext);
}
function finish(blob, ext) {
  lastBlob = blob; lastName = `year-in-the-air-${model.year}.${ext}`;
  setProg(1, `Done: ${(blob.size / 1048576).toFixed(1)} MB, ${plan.dur.toFixed(1)} s. Watch it, then save it.`);
  const v = document.createElement('video'); v.id = 'result'; v.controls = true; v.playsInline = true; v.src = URL.createObjectURL(blob);
  $('phone').append(v); $('save').hidden = false;
  const a = $('dlLink'); a.href = URL.createObjectURL(blob); a.download = lastName; a.hidden = false;
}
function hideVideo() { const v = $('result'); if (v) { URL.revokeObjectURL(v.src); v.remove(); } const a = $('dlLink'); if (a) a.hidden = true; }
// downloads: inside claude.ai the platform saves files; everywhere else a plain link does
let DL = null;
try { if (window.claude && typeof window.claude.use === 'function') window.claude.use('downloads').then(d => { DL = d; }, () => { }); } catch (e) { }
function linkDownload() {
  const a = $('dlLink'); a.href = URL.createObjectURL(lastBlob); a.download = lastName; a.hidden = false;
  a.click();
}
function save() {
  if (!lastBlob) return;
  if (DL) {
    DL.save({ filename: lastName, data: lastBlob }).then(() => { $('status').textContent = 'Saved.'; }, e => {
      const code = e && e.code;
      if (code === 'declined') $('status').textContent = 'Save cancelled.';
      else if (code === 'rate_limited') $('status').textContent = 'Another save is open. Try again in a moment.';
      else { $('status').textContent = "This view can't save files. Open the site link in Chrome to download."; }
    });
    return;
  }
  linkDownload();
  $('status').textContent = 'Downloading. If nothing appears, use the "Download MP4" link, or right-click the video and choose Save video as.';
}

// ---------------------------------------------------------------- wiring
let deb = 0; const later = () => { clearTimeout(deb); deb = setTimeout(() => { hideVideo(); $('save').hidden = true; rebuild(); }, 250); };
['flights', 'home', 'name', 'hook'].forEach(id => $(id).addEventListener('input', later));
document.querySelectorAll('input[name=speed]').forEach(r => r.addEventListener('change', () => { stop(); tNow = 0; later(); }));
$('music').addEventListener('change', () => { if (playing) { stop(); play(); } });
$('play').addEventListener('click', play);
$('scrub').addEventListener('input', () => { if (!plan) return; stop(); hideVideo(); tNow = plan.dur * $('scrub').value / 1000; frame(tNow); updTime(tNow); });
$('make').addEventListener('click', makeMP4);
$('save').addEventListener('click', save);
$('clear').addEventListener('click', () => { $('flights').value = ''; later(); $('flights').focus(); });
$('loadSample').addEventListener('click', () => { $('flights').value = SAMPLE; later(); });
$('csv').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  const txt = await f.text(), lines = parseCSV(txt);
  if (lines) { $('flights').value = lines; $('errs').textContent = ''; later(); }
  else $('errs').textContent = `Couldn't find from/to columns in ${f.name}. Paste the flights in the box instead.`;
  e.target.value = '';
});
addEventListener('keydown', e => { if (e.key === ' ' && e.target === document.body) { e.preventDefault(); play(); } });

// initial text (draft from last visit, else the sample)
let draft = null; try { draft = localStorage.getItem('yita.flights'); } catch (e) { }
$('flights').value = draft && draft.trim() ? draft : SAMPLE;

(async () => {
  try {
    if (!gl) throw new Error('WebGL is not available in this browser');
    const big = gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 8192;
    const img = new Image(); img.src = big ? 'land_8k.png' : 'land_4k.png';
    const [aps, bor] = await Promise.all([fetch('airports.json').then(r => r.json()), fetch('borders.json').then(r => r.json()), img.decode()]);
    for (const [code, lat, lon, city, cc, tz] of aps) AP.set(code, { lat, lon, city, cc, tz });
    BA = new Float32Array(bor.length * 3); BB = new Float32Array(bor.length * 3);
    bor.forEach((s, i) => { const a = vec(s[1], s[0]), b = vec(s[3], s[2]); BA.set(a, i * 3); BB.set(b, i * 3); });
    initGL(img);
    await Promise.all([document.fonts.load('700 40px Montserrat'), document.fonts.load('400 40px Montserrat')]).catch(() => { });
    ready = true; $('loading').remove(); rebuild();
  } catch (e) {
    console.error(e); $('loading').textContent = `Couldn't start the globe: ${e.message || e}`;
  }
})();
}
