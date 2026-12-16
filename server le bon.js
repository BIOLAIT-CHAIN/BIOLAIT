// BioLait Chain : serveur du jeu (Node.js + Socket.IO)
// C'est lui qui garde TOUT l'état de la partie et qui décide qui voit quoi.
const express = require('express'), http = require('http'), { Server } = require('socket.io');
const app = express(), srv = http.createServer(app), io = new Server(srv);
app.use(express.static(__dirname + '/public'));
app.get('/', (q, r) => r.sendFile(__dirname + '/index.html')); // marche aussi si index.html est à la racine

const ROUNDS = 8; // nombre de tours (8 dans les règles) : modifiable ici
const ORD = ['eleveur', 'transporteur', 'labo', 'biolait', 'distrib']; // ordre de la supply chain
const ROLES = {
  eleveur: { n: 'Éleveur bio', cash: 3, fixe: .5 },
  transporteur: { n: 'Transporteur', cash: 4, fixe: .8 },
  labo: { n: 'Laboratoire', cash: 5, fixe: .7 },
  biolait: { n: 'BioLait & Terroirs', cash: 10, fixe: 1.2 },
  distrib: { n: 'Distributeur', cash: 8, fixe: .9 }
};
const SETS = { 5: [...ORD] }; // rôles selon le nombre de joueurs
SETS[6] = [...SETS[5], 'eleveur']; SETS[7] = [...SETS[6], 'eleveur']; SETS[8] = [...SETS[7], 'distrib'];
const AL = {
  canicule: 'Canicule : le dé du froid casse sur 1 ou 2',
  panne: 'Panne du camion : 2 lots maximum collectés',
  pic: 'Pic de demande : les ventes rapportent 20 % de plus',
  audit: 'Audit surprise : un rôle est contrôlé',
  retour: 'Retour consommateur : rappel possible dès 4 au dé',
  calme: 'Semaine calme : rien à signaler'
};

const R = n => Math.floor(Math.random() * n) + 1;
const sh = a => a.map(x => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
const f1 = n => n.toFixed(1).replace('.', ',');
const BUILD = {
  lot: () => [...'A'.repeat(12), ...'B'.repeat(5), ...'C'.repeat(3)],
  cmd: () => Array.from({ length: 20 }, (_, i) => ({ canal: i < 12 ? 'GMS' : i < 17 ? 'Magasin bio' : 'Boutique usine', qte: R(3) > 2 ? 2 : 1, prix: +(2.2 + R(4) * .2).toFixed(1) })),
  alea: () => [...Object.keys(AL), ...Object.keys(AL)]
};
const newG = () => ({ phase: 'lobby', players: [], round: 0, log: [], decl: {}, pend: [], carry: [], lab: [], ana: [], stock: [], priv: {}, inc: {}, deck: {}, al: null, order: [], turn: 0, sold: 0, conf: 0, soldC: [], recalls: 0, n: 1 });
let G = newG(); const socks = {};
const P = id => G.players.find(p => p.id === id), by = r => G.players.find(q => q.role === r);
const nm = p => `${p.name} (${ROLES[p.role].n})`;
const say = t => { const n = G.n++; G.log.push({ n, t }); return n; };
const draw = k => { if (!G.deck[k] || !G.deck[k].length) G.deck[k] = sh(BUILD[k]()); return G.deck[k].pop(); };

function punish(p) { // sanction d'une fraude détectée
  p.fraud++; const big = p.fraud > 1;
  p.rep = Math.max(0, p.rep - (big ? 5 : 3)); p.cash -= big ? 4 : 2; G.inc[p.id] = 1;
  say(`🚨 ${nm(p)} : fraude détectée ! −${big ? 5 : 3} réputation, amende ${big ? 4 : 2} k€`);
}
function catchIt(d) { const p = P(d.by); if (d.err) say(`${nm(p)} : simple erreur de mesure, aucune sanction`); else punish(p); }

function startRound() {
  G.round++; G.inc = {}; G.al = draw('alea');
  say(`━━ Tour ${G.round} ━━ Carte Aléa : ${AL[G.al]}`);
  if (G.al === 'audit') {
    const d = R(6), role = d < 3 ? 'eleveur' : d === 3 ? 'transporteur' : d === 4 ? 'biolait' : d === 5 ? 'labo' : 'distrib';
    say(`Dé d'audit : ${d} → le rôle « ${ROLES[role].n} » est contrôlé sur le tour précédent`);
    Object.values(G.decl).filter(x => x.round === G.round - 1 && x.role === role && !x.done).forEach(x => { x.done = 1; if (!x.ok) catchIt(x); });
  }
  G.order = ORD.flatMap(r => G.players.filter(p => p.role === r && !p.out)); G.turn = -1; next();
}

function next() { // passe au joueur suivant dans l'ordre de la supply chain
  G.turn++; if (G.turn >= G.order.length) return endRound();
  const p = G.order[G.turn], r = p.role; let v = null;
  if (r === 'eleveur') { const k = G.players.filter(q => q.role === 'eleveur').length === 1 ? 4 : 2; v = { k: 'prod', lots: Array.from({ length: k }, () => ({ id: G.n++, vq: draw('lot') })) }; }
  else if (r === 'transporteur' && G.pend.length) { G.carry = G.pend.splice(0, G.al === 'panne' ? 2 : 4); const die = R(6); v = { k: 'froid', die, broke: die <= (G.al === 'canicule' ? 2 : 1), n: G.carry.length }; }
  else if (r === 'labo' && G.lab.length) { G.lab.forEach(l => l.m = R(6) === 1 ? (l.vq === 'B' ? 'AC'[R(2) - 1] : 'B') : l.vq); v = { k: 'ana', lots: G.lab.map(l => ({ id: l.id, m: l.m })) }; }
  else if (r === 'biolait' && G.ana.length) v = { k: 'recep', lots: G.ana.map(l => ({ id: l.id, aq: l.aq })) };
  else if (r === 'distrib' && G.stock.length) v = { k: 'vente', stock: G.stock.length, cmds: Array.from({ length: 3 }, () => ({ id: G.n++, ...draw('cmd') })) };
  if (!v) { say(`${nm(p)} n'a rien à faire ce tour`); return next(); }
  G.priv[p.id] = v; say(`Au tour de ${nm(p)}`);
}

function act(p, a) {
  if (G.phase !== 'play') return;
  if (a.t === 'contest') return contest(p, a.id);
  if (G.order[G.turn] !== p || !G.priv[p.id]) return;
  const v = G.priv[p.id]; delete G.priv[p.id]; const Q = q => q === 'A' || q === 'B' || q === 'C';
  if (v.k === 'prod') {
    const lots = v.lots.map(l => ({ ...l, farm: p.id, dq: Q((a.q || {})[l.id]) ? a.q[l.id] : l.vq }));
    const e = say(`${nm(p)} déclare ${lots.length} lot(s) : ${lots.map(l => l.dq).join(', ')}`);
    G.decl[e] = { by: p.id, role: p.role, round: G.round, ok: lots.every(l => l.dq === l.vq), lots: lots.map(l => l.id) };
    G.pend.push(...lots);
  } else if (v.k === 'froid') {
    const e = say(`${nm(p)} déclare : ${a.ok ? 'température OK' : 'rupture de la chaîne du froid'}`);
    G.decl[e] = { by: p.id, role: p.role, round: G.round, ok: !!a.ok === !v.broke, lots: G.carry.map(l => l.id) };
    if (!a.ok) { if (v.broke) p.cash -= .5; say(`Lots jetés${v.broke ? ' (−0,5 k€ de remboursement)' : ''}`); G.carry = []; }
    else { if (v.broke) G.carry.forEach(l => l.vq = 'C'); G.lab = G.carry; G.carry = []; }
  } else if (v.k === 'ana') {
    const m = Object.fromEntries(v.lots.map(l => [l.id, l.m]));
    G.lab.forEach(l => { const q = (a.q || {})[l.id]; l.aq = Q(q) ? q : m[l.id]; });
    p.cash -= .1 * G.lab.length;
    const e = say(`${nm(p)} annonce : ${G.lab.map(l => l.aq).join(', ')} (analyses : −${f1(.1 * G.lab.length)} k€)`);
    G.decl[e] = { by: p.id, role: p.role, round: G.round, ok: G.lab.every(l => l.aq === l.vq), err: G.lab.every(l => l.aq === m[l.id]), lots: G.lab.map(l => l.id) };
    G.ana = G.lab; G.lab = [];
  } else if (v.k === 'recep') {
    const pay = { A: 1, B: .6, C: 0 };
    G.ana.forEach(l => {
      if ((a.acc || {})[l.id]) {
        const fm = P(l.farm); fm.cash += pay[l.aq]; p.cash -= pay[l.aq] + .5; G.stock.push({ id: l.id, vq: l.vq, dlc: 3 });
        say(`Lot ${l.aq} accepté : ${fm.name} reçoit ${pay[l.aq]} k€ (smart contract). Fabrication : −0,5 k€`);
      } else say(`Lot ${l.aq} refusé`);
    });
    G.ana = [];
  } else if (v.k === 'vente') {
    v.cmds.filter(c => (a.ids || []).includes(c.id)).forEach(c => {
      if (G.stock.length < c.qte) return say(`Commande ${c.canal} ×${c.qte} impossible : stock insuffisant`);
      G.stock.sort((x, y) => x.dlc - y.dlc); const ls = G.stock.splice(0, c.qte), pr = c.prix * (G.al === 'pic' ? 1.2 : 1);
      by('biolait').cash += pr * c.qte - .6 * c.qte; by('transporteur').cash += .2 * c.qte; p.cash += .4 * c.qte;
      const bad = ls.filter(l => l.vq === 'C'); G.sold += c.qte; G.conf += c.qte - bad.length; G.soldC.push(...bad);
      say(`${c.canal} : ${c.qte} lot(s) livré(s) à ${f1(pr)} k€/lot. Transporteur +0,2 k€/lot, distributeur +0,4 k€/lot`);
    });
  }
  next();
}

function contest(p, id) { // n'importe quel joueur peut contester une déclaration du tour en cours
  const d = G.decl[id]; if (!d || d.done || d.round !== G.round || d.by === p.id) return;
  d.done = 1; const c = p.out || p.rep <= 6 ? 0 : .3; p.cash -= c; const a = P(d.by);
  if (!d.ok) { say(`🔎 ${nm(p)} conteste ${nm(a)} : contre-analyse… la déclaration était fausse ! (+0,5 k€, +1 réputation)`); catchIt(d); p.cash += .5; p.rep = Math.min(15, p.rep + 1); }
  else { say(`🔎 ${nm(p)} conteste ${nm(a)} : la déclaration était honnête. −1 réputation pour ${p.name}`); p.rep = Math.max(0, p.rep - 1); G.inc[p.id] = 1; }
}

function endRound() {
  say('Fin de tour'); const thr = G.al === 'retour' ? 4 : 5;
  G.soldC = G.soldC.filter(l => {
    const d = R(6); if (d < thr) { say(`Dé du consommateur : ${d} → aucune plainte (pour l'instant)`); return true; }
    G.recalls++; say(`Dé du consommateur : ${d} → RAPPEL PRODUIT ! La traçabilité remonte la chaîne.`);
    Object.values(G.decl).filter(x => !x.done && x.lots.includes(l.id)).forEach(x => { x.done = 1; if (!x.ok) catchIt(x); });
    return false;
  });
  G.players.filter(p => !p.out).forEach(p => { p.cash -= ROLES[p.role].fixe; if (!G.inc[p.id] && p.rep < 15) p.rep++; });
  G.stock.forEach(l => l.dlc--); const ex = G.stock.filter(l => l.dlc <= 0).length;
  if (ex) { say(`${ex} lot(s) périmé(s) jeté(s)`); G.stock = G.stock.filter(l => l.dlc > 0); }
  say('Charges fixes payées. +1 réputation pour les joueurs sans incident.');
  G.players.forEach(p => { p.cash = +p.cash.toFixed(2); if (!p.out && (p.rep <= 0 || p.cash < -3)) { p.out = true; say(`${nm(p)} est éliminé : il devient régulateur (contestations gratuites)`); } });
  if (G.round >= ROUNDS) { G.phase = 'end'; say('🏁 Fin de la partie !'); return; }
  startRound();
}

function view(p) { // ce que CE joueur a le droit de voir
  const cur = G.phase === 'play' ? G.order[G.turn] : null;
  const pct = G.sold ? G.conf / G.sold : 1, bonus = (pct >= .8 ? 5 : 0) - (G.recalls >= 2 ? 5 : 0);
  return {
    phase: G.phase, round: G.round, max: ROUNDS, al: G.al && AL[G.al], me: p.id, host: G.players[0] && G.players[0].id,
    players: G.players.map(q => ({ id: q.id, name: q.name, role: q.role, rn: q.role && ROLES[q.role].n, cash: q.cash, rep: q.rep, out: q.out })),
    cur: cur && cur.id, curRole: cur && ROLES[cur.role].n, priv: cur && cur === p ? G.priv[p.id] : null, cost: p.out || p.rep <= 6 ? 0 : .3,
    log: G.log.slice(-150).reverse().map(e => { const d = G.decl[e.n]; return { n: e.n, t: e.t, c: !!(d && !d.done && d.round === G.round && d.by !== p.id && G.phase === 'play') }; }),
    end: G.phase === 'end' ? { bonus, pct } : null
  };
}
const send = () => G.players.forEach(p => socks[p.id] && socks[p.id].emit('state', view(p)));

io.on('connection', s => {
  s.emit('state', view({ id: null, rep: 10 }));
  s.on('hello', ({ id }) => { if (P(id)) { socks[id] = s; s.pid = id; send(); } });
  s.on('join', ({ id, name }) => {
    let p = P(id);
    if (!p) {
      if (G.phase !== 'lobby' || G.players.length >= 8) return s.emit('err', 'Partie complète ou déjà commencée.');
      p = { id, name: String(name || 'Joueur').slice(0, 16), role: null, cash: 0, rep: 10, fraud: 0, out: false }; G.players.push(p);
    }
    socks[id] = s; s.pid = id; send();
  });
  s.on('start', () => {
    if (s.pid !== (G.players[0] || {}).id || G.phase !== 'lobby' || G.players.length < 5) return;
    const set = sh(SETS[G.players.length]); G.players.forEach((p, i) => { p.role = set[i]; p.cash = ROLES[p.role].cash; });
    G.phase = 'play'; say(`La partie commence à ${G.players.length} joueurs. Les rôles sont attribués !`); startRound(); send();
  });
  s.on('act', a => { const p = P(s.pid); if (p) act(p, a || {}); send(); });
  s.on('restart', () => {
    if (s.pid !== (G.players[0] || {}).id || G.phase !== 'end') return;
    const ps = G.players; G = newG(); G.players = ps.map(p => ({ ...p, role: null, cash: 0, rep: 10, fraud: 0, out: false })); send();
  });
});
srv.listen(process.env.PORT || 3000, () => console.log('BioLait Chain : http://localhost:' + (process.env.PORT || 3000)));
