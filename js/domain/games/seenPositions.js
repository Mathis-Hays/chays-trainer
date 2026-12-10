/**
 * domain/games/seenPositions.js
 * ──────────────────────────────────────────────────────────────────────────
 * Positions vues en partie : celles où j'avais le trait dans une de mes parties archivées (GameArchive),
 * sur les PLIES premiers demi-coups. Sert au filtre « Vu en partie » de l'Entraînement (préférence trainSeen).
 *   refresh()                 relit l'archive et rejoue les coups des parties encore inconnues, par paquets de CHUNK (l'écran
 *                             répond entre deux) ; positions de chaque partie gardées en mémoire (id → clés) : une archive
 *                             inchangée ne rejoue rien ; annonce Bus 'seen:ready' au premier calcul et quand le résultat change.
 *   has(couleur, clé)         la position a-t-elle été atteinte ?   count(couleur, clé) : combien de parties.
 *   countIn(répertoire, couleurs)   positions du répertoire déjà atteintes.
 * L'archive n'est ni sauvegardée ni synchronisée : rien n'est stocké ici non plus, tout se recalcule au lancement ;
 * Bus 'games:analysed' relit l'archive, sans rejouer les parties déjà vues (mesure de décembre 2026 : 7 500 parties,
 * 0,55 s d'un bloc rejouées deux fois par lancement, 2,3 s chacune sur un processeur 4 fois plus lent). Sous MIN positions, le filtre est suspendu.
 */

'use strict';

const SeenPositions = (function () {
    const PLIES = 40, MIN = 5, CHUNK = 250;
    let seen = { w: new Map(), b: new Map() }, ready = false, busy = null, again = false, sign = '';
    const memo = new Map();                                    // id de partie → { color, keys } (positions distinctes)

    // Positions distinctes où j'avais le trait, sur les PLIES premiers demi-coups.
    function keysOf(g) {
        let pos = Chess.start();
        const keys = new Set();
        for (let i = 0; i < Math.min(PLIES, g.sans.length); i++) {
            if (pos.turn === g.color) keys.add(Chess.key(pos));
            const uci = GamePositions.uciOf(pos, g.sans[i]);
            if (!uci) break;
            pos = Chess.play(pos, uci);
        }
        return [...keys];
    }
    const usable = g => g && Array.isArray(g.sans) && g.sans.length && (g.color === 'w' || g.color === 'b');
    function tally(list) {
        const out = { w: new Map(), b: new Map() };
        list.forEach(x => x.keys.forEach(k => out[x.color].set(k, (out[x.color].get(k) || 0) + 1)));   // une partie compte une fois par position
        return out;
    }

    function scan(games) {
        return tally(games.filter(usable).map(g => ({ color: g.color, keys: keysOf(g) })));
    }

    async function rebuild(games) {
        const list = [];
        let fresh = 0;
        for (const g of games) {
            if (!usable(g)) continue;
            const id = g.id ? g.color + '|' + g.id : null;
            let x = id && memo.get(id);
            if (!x) {
                x = { color: g.color, keys: keysOf(g) };
                if (id) memo.set(id, x);
                if (++fresh % CHUNK === 0) await new Promise(r => setTimeout(r));
            }
            list.push(x);
        }
        const next = tally(list), s = ['w', 'b'].map(c => next[c].size + ':' + [...next[c].values()].reduce((a, b) => a + b, 0)).join('|');
        seen = next;
        const changed = s !== sign;
        sign = s;
        return changed;
    }

    function refresh() {
        if (busy) { again = true; return busy; }
        busy = Promise.resolve(typeof GameArchive !== 'undefined' ? GameArchive.all() : [])
            .then(games => rebuild(games || []))
            .catch(() => false)                                 // archive illisible : filtre suspendu
            .then(changed => {
                const first = !ready;
                ready = true; busy = null;
                if ((first || changed) && typeof Bus !== 'undefined') Bus.emit('seen:ready');
                if (again) { again = false; refresh(); }
            });
        return busy;
    }

    const has = (color, key) => !!(seen[color] && seen[color].has(key));
    const count = (color, key) => (seen[color] && seen[color].get(key)) || 0;
    function countIn(rep, colors) {
        let n = 0;
        (colors || ['w', 'b']).forEach(c => { if (seen[c].size) Object.keys(readDBFor(rep, c)).forEach(k => { if (seen[c].has(k)) n++; }); });
        return n;
    }

    if (typeof Bus !== 'undefined') Bus.on('games:analysed', () => { refresh(); });

    return { MIN, PLIES, scan, refresh, has, count, countIn, ready: () => ready, _set: s => { seen = s; ready = true; sign = ''; } };
})();
