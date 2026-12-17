/* HoopRadar · module « absents » partagé avec PronoBasket et PronoHockey.
   Charge les blessés et les stats ESPN, puis corrige les chances de victoire d'un match
   avec les mêmes règles que l'appli HoopRadar. */
(function () {
  "use strict";
  const CFG = {
    nba: { api: "https://site.api.espn.com/apis/site/v2/sports/basketball/nba", stats: "https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/statistics/byathlete", sort: "offensive.avgPoints:desc" },
    nhl: { api: "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl", stats: "https://site.web.api.espn.com/apis/common/v3/sports/hockey/nhl/statistics/byathlete", sort: "offensive.points:desc" }
  };
  const D = {}, P = {}, subs = [];
  const ls = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
  const getJ = async u => { const r = await fetch(u); if (!r.ok) throw new Error(r.status); return r.json(); };
  const norm = s => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

  function weight(s) {
    const x = (s || "").toLowerCase();
    if (x.includes("reserve") || x.includes("out") || x.includes("susp")) return 1;
    if (x.includes("doubt")) return .85;
    if (x.includes("prob")) return .15;
    return .5; // incertain / jour par jour
  }
  async function fetchAll(sp) {
    const c = CFG[sp], players = {}, teams = {};
    let page = 1, pages = 1;
    do {
      const j = await getJ(`${c.stats}?region=us&lang=en&contentorigin=espn&isqualified=false&limit=250&page=${page}&sort=${c.sort}`);
      const cats = {}; (j.categories || []).forEach(k => cats[k.name] = k.names);
      (j.athletes || []).forEach(a => {
        const at = a.athlete, v = {};
        (a.categories || []).forEach(k => (cats[k.name] || []).forEach((n, i) => { if (!(n in v)) v[n] = k.values?.[i]; }));
        const tm = String(at.teamId || ""); if (!tm) return;
        const t = (at.teams || []).find(x => String(x.id) === tm) || {};
        if (!teams[tm]) teams[tm] = { id: tm, names: [t.shortDisplayName, t.name, t.displayName, t.abbreviation, at.teamName, at.teamShortName].filter(Boolean).map(norm) };
        const p = { tm, pos: at.position?.abbreviation || "" };
        if (sp === "nba") Object.assign(p, { gp: Math.round(v.gamesPlayed || 0), pts: v.avgPoints || 0, reb: v.avgRebounds || 0, ast: v.avgAssists || 0 });
        else Object.assign(p, { gp: Math.round(v.games || 0), g: v.goals || 0, a: v.assists || 0, toi: (v.timeOnIcePerGame || 0) > 200 ? v.timeOnIcePerGame / 60 : (v.timeOnIcePerGame || 0), sv: (v.savePct || 0) > 1 ? v.savePct / 100 : (v.savePct || 0) });
        players[at.id] = p;
      });
      pages = j.pagination?.pages || 1; page++;
    } while (page <= pages && page <= 6);
    const inj = await getJ(c.api + "/injuries"), list = [];
    (inj.injuries || []).forEach(t => (t.injuries || []).forEach(i => {
      const a = i.athlete || {}, h = (a.links?.[0]?.href || a.headshot?.href || ""), m = h.match(/id\/(\d+)/) || h.match(/full\/(\d+)\.png/);
      if (m) list.push({ pid: m[1], tm: String(a.team?.id || t.id), st: i.status || "" });
    }));
    return { players, teams, list };
  }
  function build(sp, raw) {
    const games = {}, goalies = {};
    Object.entries(raw.players).forEach(([id, p]) => {
      games[p.tm] = Math.max(games[p.tm] || 0, p.gp);
      if (sp === "nhl" && p.pos === "G") (goalies[p.tm] ||= []).push(Object.assign({ id }, p));
    });
    Object.values(goalies).forEach(g => g.sort((a, b) => b.gp - a.gp));
    const loss = {};
    raw.list.forEach(x => {
      const p = raw.players[x.pid]; if (!p || p.gp < 1) return;
      const share = Math.min(1, p.gp / Math.max(games[x.tm] || p.gp, 1)), w = weight(x.st);
      const L = loss[x.tm] ||= { att: 0, def: 0 };
      if (sp === "nba") { L.att += Math.max(0, (p.pts + 0.7 * p.ast + 0.4 * p.reb) * 0.22 - 1) * w * share; return; }
      if (p.pos === "G") {
        const gs = goalies[x.tm] || [], tot = gs.reduce((s, g) => s + g.gp, 0) || 1;
        const starter = (gs[0] && gs[0].id === x.pid && p.gp / tot >= .45) || p.gp / tot >= .5;
        if (!starter) return;
        const back = gs.find(g => g.id !== x.pid), bsv = back ? back.sv : p.sv - 0.008;
        L.def += Math.min(0.6, Math.max(0.05, 29 * (p.sv - bsv))) * w * share; return;
      }
      L.att += (0.35 * (p.g + 0.5 * p.a) / p.gp + (p.pos === "D" && p.toi >= 20 ? 0.06 : 0)) * w * share;
    });
    return { loss, teams: raw.teams };
  }
  function load(sp) {
    if (P[sp]) return P[sp];
    const c = ls.get("hra_" + sp);
    if (c && Date.now() - c.t < 30 * 60e3) { D[sp] = c.d; return P[sp] = Promise.resolve(D[sp]); }
    return P[sp] = fetchAll(sp).then(raw => { D[sp] = build(sp, raw); ls.set("hra_" + sp, { t: Date.now(), d: D[sp] }); subs.forEach(f => { try { f(sp); } catch (e) { } }); return D[sp]; })
      .catch(e => { P[sp] = null; throw e; });
  }
  function teamId(sp, idOrName) {
    const d = D[sp]; if (!d) return null;
    if (d.teams[String(idOrName)]) return String(idOrName);
    const n = norm(idOrName); if (!n) return null;
    const t = Object.values(d.teams).find(t => t.names.includes(n)) || Object.values(d.teams).find(t => t.names.some(x => x && (x.endsWith(n) || n.endsWith(x))));
    return t ? t.id : null;
  }
  const lossOf = (sp, tm) => (D[sp] && D[sp].loss[tm]) || { att: 0, def: 0 };
  function phi(x) { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp(-x * x / 2);
    const q = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - q : q; }
  // NBA : écart attendu (dom - ext) et sa dispersion, comme dans PronoBasket
  function nba(dom, ext, mm, sig) {
    const a = teamId("nba", dom), b = teamId("nba", ext); if (!a || !b || !sig) return null;
    const p = phi((mm - lossOf("nba", a).att + lossOf("nba", b).att) / sig);
    return { dom: p, ext: 1 - p };
  }
  // NHL : buts attendus de chaque équipe (loi de Poisson), comme dans PronoHockey
  function nhl(domId, extId, lD, lE) {
    if (!D.nhl) return null;
    const a = String(domId), b = String(extId), la = lossOf("nhl", a), lb = lossOf("nhl", b);
    const x = Math.max(1.2, lD - la.att + lb.def), y = Math.max(1.2, lE - lb.att + la.def);
    const poi = (l, k) => { let r = Math.exp(-l); for (let i = 1; i <= k; i++) r *= l / i; return r; };
    let dom = 0, nul = 0; for (let i = 0; i <= 12; i++) for (let k = 0; k <= 12; k++) { const p = poi(x, i) * poi(y, k); if (i > k) dom += p; else if (i === k) nul += p; }
    const p = dom + nul * x / (x + y);
    return { dom: p, ext: 1 - p };
  }
  // Petit encadré prêt à afficher
  function box(sp, rows) {
    const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const r = rows.map(([nom, base, reel]) => {
      const d = Math.round(reel * 100) - Math.round(base * 100);
      const col = d <= -2 ? "#ff6b6b" : d >= 2 ? "#3fbf7f" : "inherit";
      return `<span style="white-space:nowrap"><b>${esc(nom)} ${Math.round(reel * 100)} %</b>${d ? ` <span style="color:${col};font-weight:700">(${d > 0 ? "+" : "−"}${Math.abs(d)})</span>` : ""}</span>`;
    }).join(" · ");
    return `<div class="hr-box" onclick="event.stopPropagation()" style="margin-top:8px;padding:8px 10px;border-radius:10px;background:rgba(255,122,26,.08);border:1px solid rgba(255,122,26,.35);font-size:13px;line-height:1.5">
      🚑 <span style="opacity:.8">Avec les absents :</span> ${r}
      <a href="../hoopradar/?sport=${sp}" style="float:right;color:#ff9a4a;font-weight:700;text-decoration:none">HoopRadar ›</a></div>`;
  }
  window.HR = { load, nba, nhl, box, ready: sp => !!D[sp], onUpdate: f => subs.push(f) };
})();
