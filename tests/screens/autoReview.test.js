// Lancer : node tests/screens/autoReview.test.js   — parties relues toutes seules (AutoReview, refonte lot 5) : les dernières parties
// du compte relié passent par la même analyse qu'« Analyser mes parties » ; une nouveauté devient l'étape « Après vos parties »
// d'Aujourd'hui ; au plus une fois toutes les 6 heures ; sans pseudo, rien n'est tenté. Réseau simulé (Chess.com).
const { bootApp } = require('../_app.js');
const assert = require('assert');
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok  ', name); };

(async () => {
    const { dom, errors } = await bootApp();
    const w = dom.window, $ = s => w.document.querySelector(s);
    // Répertoire : 1. e4 aux Blancs ; après 1. e4 e5, 2. Cf3. Une partie arrive avec 1. e4 c6 : nouveauté, rien à répondre.
    w.eval(`(() => {
        const db = {}, put = (pre, move) => { const pos = Chess.replay(pre); db[Chess.key(pos)] = { move, san: Chess.san(pos, move), attempts: 3, failures: 0, path: pre.concat(move), ply: pre.length + 1, due: Date.now() + 864e5, interval: 3 }; };
        put([], 'e2e4'); put(['e2e4', 'e7e5'], 'g1f3');
        dataStore.set(dbKeyFor(currentRepertoire, 'w'), JSON.stringify(db));
        dataStore.set(dbKeyFor(currentRepertoire, 'b'), '{}');
        window.__fetches = 0;
        const end = Math.floor(Date.now() / 1000);
        window.fetch = async url => { window.__fetches++; return /archives$/.test(url)
            ? { status: 200, ok: true, json: async () => ({ archives: ['https://api.chess.com/pub/player/moi/games/2026/11'] }) }
            : { status: 200, ok: true, json: async () => ({ games: [{ rules: 'chess', end_time: end, pgn: '[White "Moi"]\\n[Black "Ondine"]\\n\\n1. e4 c6 2. d4 d5 *' }] }) }; };
    })()`);

    await t('sans pseudo relié : rien n\'est tenté', async () => {
        w.eval(`appSettings.chesscomUser = ''; appSettings.lichessUser = ''`);
        assert.strictEqual(await w.eval('AutoReview.run({ force: true })'), null);
        assert.strictEqual(w.__fetches, 0);
    });

    await t('pseudo relié : la partie est relue, la nouveauté devient l\'étape « Après vos parties »', async () => {
        w.eval(`appSettings.chesscomUser = 'Moi'; switchHomeTab('play'); dataStore.setJSON(AutoReview.KEY, 0)`);
        const res = await w.eval('AutoReview.run()');
        assert.strictEqual(res.games, 1);
        assert.strictEqual(res.novelties, 1);
        assert.strictEqual(w.eval('HomePanels.novelties().length'), 1, 'au journal, comme une analyse à la main');
        const step = $('#hp-today .hp-step[data-arg="news"]');
        assert(step, 'étape « Après vos parties » dans le plan du jour');
        assert.strictEqual(step.querySelector('.hp-step-end .count').textContent, '1');
    });

    await t('au plus une fois toutes les 6 heures ; « force » passe outre', async () => {
        const before = w.__fetches;
        assert.strictEqual(await w.eval('AutoReview.run()'), null, 'trop tôt');
        assert.strictEqual(w.__fetches, before);
        assert(await w.eval('AutoReview.run({ force: true })'));
        assert(w.__fetches > before);
        assert.strictEqual(w.eval('HomePanels.novelties().length'), 1, 'relire la même partie ne la double pas');
    });

    await t('« À traiter » par compte : autre pseudo relié, seules ses parties ; retour, les anciennes ; PGN collé et pseudo inconnu gardés', async () => {
        const vs = () => JSON.parse(w.eval(`JSON.stringify(HomePanels.novelties().map(x => x.vs).sort())`)), tick = () => new Promise(r => setTimeout(r, 300));
        w.eval(`(() => {
            const l = readLedger(), id = Object.keys(l)[0], add = (k, o) => { l[k] = { ...JSON.parse(JSON.stringify(l[id])), ...o }; if (!o.me) delete l[k].me; };
            add('chess.com/game/live/9', { src: 'chesscom', vs: 'DeMoi', me: 'moi', at: 1 });
            add('chess.com/game/live/8', { src: 'chesscom', vs: 'Ancienne', at: 5000000 });
            add('pgn:zz', { src: 'pgn', vs: 'Colle', at: 2 });
            writeLedger(l);
            window.__f = window.fetch;
            window.fetch = async url => /archives$/.test(url) ? { status: 200, ok: true, json: async () => ({ archives: ['https://a/2026/12'] }) }
                : { status: 200, ok: true, json: async () => ({ games: [{ rules: 'chess', end_time: 1790000000, pgn: '[White "Zoe"]\\n[Black "DeZoe"]\\n[Link "https://www.chess.com/game/live/77"]\\n\\n1. e4 d5 2. exd5 *' }] }) };
            setPref('chesscomUser', 'Zoe');
        })()`);
        await tick();
        assert.deepStrictEqual(vs(), ['Ancienne', 'Colle', 'DeZoe', 'Ondine'], 'relues sans attendre 6 h ; « Ondine » vient d\'un PGN sans adresse');
        assert.strictEqual(w.eval(`attributeLedger([{ site: 'chesscom', color: 'w', start: 5000500, user: 'moi' }])`), 1);
        assert.deepStrictEqual(vs(), ['Colle', 'DeZoe', 'Ondine'], 'ancienne partie rattachée à « moi »');
        assert.strictEqual(w.eval(`attributeLedger([{ site: 'chesscom', color: 'w', start: 5000500, user: 'moi' }])`), 0);
        w.eval(`window.fetch = window.__f; setPref('chesscomUser', 'Moi')`);
        await tick();
        assert.deepStrictEqual(vs(), ['Ancienne', 'Colle', 'DeMoi', 'Ondine']);
        w.eval(`setPref('chesscomUser', '')`);
        assert.strictEqual(vs().length, 5, 'aucun compte relié : tout reste visible');
        w.eval(`setPref('chesscomUser', 'Moi')`);
        await tick();
    });

    await t('réseau en panne : silence, rien d\'écrit', async () => {
        w.eval(`window.fetch = () => Promise.reject(new Error('coupé')); dataStore.setJSON(AutoReview.KEY, 0)`);
        const res = await w.eval('AutoReview.run()');
        assert.strictEqual(res.games, 0);
    });

    await t('aucune erreur JS', () => { assert.deepStrictEqual(errors, []); });
    w.close();
    console.log(`\n${n} tests réussis.`);
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
